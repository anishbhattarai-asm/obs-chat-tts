// The limits the control page can change, and its two presets. The control
// page's choice is saved in data/limits.json and applies on top of
// config.json, until those limits are edited in config.json by hand.

export const PRESETS = {
  small: { perUser: { minIntervalSec: 10, maxPerWindow: 20, windowMin: 10 }, duplicates: { windowSec: 60 }, global: { maxPerMinute: 8 }, queue: { maxSize: 3 } },
  busy: { perUser: { minIntervalSec: 30, maxPerWindow: 5, windowMin: 10 }, duplicates: { windowSec: 60 }, global: { maxPerMinute: 8 }, queue: { maxSize: 3 } },
};

export function limitValues(c) {
  return {
    perUser: {
      minIntervalSec: c.perUser.minIntervalSec,
      maxPerWindow: c.perUser.maxPerWindow,
      windowMin: c.perUser.windowMin,
      regulars: { enabled: c.perUser.regulars.enabled, minIntervalSec: c.perUser.regulars.minIntervalSec },
    },
    duplicates: { windowSec: c.duplicates.windowSec },
    global: { maxPerMinute: c.global.maxPerMinute },
    queue: { maxSize: c.queue.maxSize },
  };
}

// Only the known keys, as numbers and true/false; anything else is dropped.
// Bad numbers stay bad (NaN) so that validation reports them.
export function cleanLimits(v) {
  const num = (x) => (x === undefined || x === null || x === "" ? undefined : Number(x));
  const bool = (x) => (typeof x === "boolean" ? x : undefined);
  return {
    perUser: {
      minIntervalSec: num(v?.perUser?.minIntervalSec),
      maxPerWindow: num(v?.perUser?.maxPerWindow),
      windowMin: num(v?.perUser?.windowMin),
      regulars: { enabled: bool(v?.perUser?.regulars?.enabled), minIntervalSec: num(v?.perUser?.regulars?.minIntervalSec) },
    },
    duplicates: { windowSec: num(v?.duplicates?.windowSec) },
    global: { maxPerMinute: num(v?.global?.maxPerMinute) },
    queue: { maxSize: num(v?.queue?.maxSize) },
  };
}

// A copy of the config with these limits in place (undefined keeps the old value).
export function withLimits(cfg, values) {
  const put = (base, over) => {
    const out = { ...base };
    for (const [k, v] of Object.entries(over ?? {})) {
      if (v === undefined) continue;
      out[k] = v && typeof v === "object" && !Array.isArray(v) ? put(base?.[k] ?? {}, v) : v;
    }
    return out;
  };
  return put(cfg, values);
}

// "small", "busy" or null, for the values now in use.
export function presetOf(values) {
  const same = (want, have) => Object.entries(want).every(([k, v]) => (v && typeof v === "object" ? same(v, have?.[k]) : have?.[k] === v));
  return Object.keys(PRESETS).find((name) => same(PRESETS[name], values)) ?? null;
}
