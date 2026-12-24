// Fake chat for testing without going live. Messages look like the YouTube
// client's output, with publishedAt set to the moment they are "sent".

// Small seeded random generator so the spam test is the same every run.
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const USERS = [
  { userId: "UCowner0000000000000000", user: "StreamerOwner", isOwner: true },
  { userId: "UCmod00000000000000001", user: "ModRavi", isModerator: true },
  { userId: "UCmod00000000000000002", user: "ModSimran", isModerator: true },
  ...["Aarav", "Gurpreet", "Sita", "Harjot"].map((n, i) => ({ userId: `UCmember000000000000${i + 1}`, user: `${n}Member`, isMember: true })),
  ...["Rohan", "Priya", "Bikash", "Manpreet", "Aditya", "Kiran", "Sandeep", "Neha", "Arjun", "Pooja", "Rahul", "Anmol"].map((n, i) => ({ userId: `UCviewer00000000000${String(i + 1).padStart(2, "0")}`, user: `${n}${100 + i}` })),
  { userId: "UCbadname0000000000001", user: "ChutiyaGamer99" },
];

const POOLS = {
  normal: [
    "bhai kya kar raha hai", "bro ye game op hai", "bhai next match kab kheloge", "stream mast hai bhai", "hello bro, love from Delhi",
    "aaj ka scrim kab hai", "headshot op bhai", "ki haal hai veere", "veere tusi bahut vadiya khed rahe ho", "paaji next match kado lagauna",
    "ਕੀ ਹਾਲ ਹੈ ਵੀਰੇ", "ਬਹੁਤ ਵਧੀਆ ਖੇਡ ਰਹੇ ਹੋ", "भाई क्या कर रहे हो", "kasto cha dai", "ramro khelnu bhayo dai", "love from Kathmandu",
    "GG bro", "bhai thoda slow chal", "camp mat kar bhai", "rush karo rush", "bhai gun konsi hai", "ye map mast hai", "sub kar diya bhai",
    "where we land bro", "kal live aaoge kya", "kiddan paaji", "sanu vi khilao veere", "bhai sensitivity kitni hai",
  ],
  innocent: [
    "chutney recipe kab aayega", "Gandhi jayanti ki chutti hai", "class khatam karke aaya", "kya chakka mara", "mujhe bhi khilao",
    "chod do bhai ye match", "Scunthorpe se hello", "mera kutta so raha hai", "ganda game tha yaar", "ladoo khao bhai", "therapist ne bola rest karo",
    "assassin creed khelo next", "cocktail party kab", "Dickens ki book padh raha", "genda phool gana lagao",
  ],
  copypasta: ["SUBSCRIBE TO MY CHANNEL", "first", "pls reply bhai pls reply", "bhai mera naam bolo"],
  repeat: ["heyyyyyy bhai", "heyyy bhai", "hey bhai!!!", "lol lol lol lol", "bhai bhai bhai bhai bhai"],
  link: ["check www.freegift.com", "free uc at bgmi-uc.xyz", "join t.me/freeuc", "go to freeuc dot com", "discord.gg/abc123", "https://bit.ly/x1"],
  phone: ["call me 9841234567", "whatsapp +91 98765 43210", "mera number 98-4123-4567"],
  email: ["mail me at test.user@example.com", "contact abc123 [at] gmail [dot] com"],
  emoji: ["😂😂😂", "🔥🔥", "❤️", ":hand-pink-waving:", "👍"],
  symbol: ["!!!!", "???", "...", "+++"],
  blocked: [
    "bhai tu chutiya hai", "f u c k this game", "sh1t game", "b.h.o.s.d.i.k.e", "madar chod", "ch00tiya", "fuuuuck", "f\u200Buck you",
    "मादरचोद", "muji kasto khelcha", "machikne", "ਫੁੱਦੀ", "pencho game", "teri maa ki chut", "$h!t stream", "ʙɪᴛᴄʜ", "ｆｕｃｋ", "bhen chod",
    "c.h.u.t.i.y.a", "f*ck", "bh0sdike",
  ],
  long: [
    "bhai ye wala match bahut hi jyada intense tha aur mujhe laga ki aap jeet jaoge lekin last zone mein sab gadbad ho gaya, next time pakka jeetna",
    "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone",
  ],
};

export function makeMessage(u, text, now, n) {
  return { kind: "message", id: `fake-${n}`, userId: u.userId, user: u.user, text, publishedAt: now, isOwner: !!u.isOwner, isModerator: !!u.isModerator, isMember: !!u.isMember, source: "fake" };
}

// The spam test: count messages within durationMs from all USERS.
export function spamScenario({ count = 200, durationMs = 30000, seed = 42, prefix = "!tts" } = {}) {
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const weights = [["normal", 50], ["innocent", 15], ["copypasta", 25], ["repeat", 15], ["link", 12], ["phone", 6], ["email", 5], ["emoji", 12], ["symbol", 5], ["blocked", 35], ["long", 6], ["noprefix", 14]];
  const total = weights.reduce((a, [, w]) => a + w, 0);
  const out = [];
  for (let n = 0; n < count; n++) {
    let x = r() * total;
    let kind = weights[0][0];
    for (const [k, w] of weights) { if ((x -= w) < 0) { kind = k; break; } }
    // Copypasta comes from many different users; repeats from a few spammers.
    const u = kind === "repeat" ? USERS[7 + Math.floor(r() * 3)] : pick(USERS);
    const body = kind === "noprefix" ? pick(POOLS.normal) : pick(POOLS[kind]);
    const text = kind === "noprefix" ? body : `${prefix} ${body}`;
    out.push({ atMs: Math.floor(r() * durationMs), user: u, text, kind });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

// Demo mode: a message every 2 to 6 s, mostly fine, sometimes not.
export class FakeChat {
  constructor({ onMessage, clock, mode = "demo", prefix = "!tts", log = console }) {
    Object.assign(this, { onMessage, clock, mode, prefix, log });
    this.n = 0;
    this.timers = [];
  }

  start() {
    if (this.mode === "spam") {
      const plan = spamScenario({ prefix: this.prefix });
      const t0 = Date.now();
      for (const p of plan) {
        this.timers.push(setTimeout(() => this.onMessage(makeMessage(p.user, p.text, this.clock.now(), ++this.n)), p.atMs));
      }
      this.log.info(`fake chat: spam test, ${plan.length} messages over 30 s from ${USERS.length} users`);
      this.timers.push(setTimeout(() => this.log.info(`fake chat: spam test finished sending after ${((Date.now() - t0) / 1000).toFixed(1)} s`), 30500));
      return;
    }
    const r = rng(Date.now() & 0xffff);
    const tick = () => {
      const roll = r();
      // "showcase" (demo mode for screenshots) never sends offensive words.
      const pool = this.mode === "showcase"
        ? (roll < 0.75 ? POOLS.normal : roll < 0.85 ? POOLS.innocent : roll < 0.93 ? POOLS.link : POOLS.repeat)
        : (roll < 0.7 ? POOLS.normal : roll < 0.8 ? POOLS.innocent : roll < 0.9 ? POOLS.blocked : POOLS.link);
      const u = USERS[1 + Math.floor(r() * (USERS.length - 2))];
      const text = `${r() < 0.85 ? `${this.prefix} ` : ""}${pool[Math.floor(r() * pool.length)]}`;
      this.onMessage(makeMessage(u, text, this.clock.now(), ++this.n));
      this.timers.push(setTimeout(tick, 2000 + r() * 4000));
    };
    this.timers.push(setTimeout(tick, 1500));
    this.log.info(`fake chat: ${this.mode === "showcase" ? "demo with invented chatters" : "demo mode"}, one message every 2 to 6 s`);
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}
