// Messages waiting to be spoken. Pure data: the engine owns all timers.
// An item is dropped when it has not started playing within maxAgeMs of
// when the app received it, or maxSinceSentMs after it was sent (so a
// message that arrived late, during a longer wait for the next check, still
// gets its time, but nothing very old is read). When full, the oldest
// waiting item makes room.
export class SpeechQueue {
  constructor({ maxSize, maxAgeMs, maxSinceSentMs = Infinity }) {
    this.items = [];
    this.configure({ maxSize, maxAgeMs, maxSinceSentMs });
  }

  configure({ maxSize, maxAgeMs, maxSinceSentMs = Infinity }) {
    this.maxSize = maxSize;
    this.maxAgeMs = maxAgeMs;
    this.maxSinceSentMs = maxSinceSentMs;
  }

  // Why an item is too old now, or null.
  tooOld(i, now) {
    if (now - (i.receivedAt ?? i.publishedAt) > this.maxAgeMs) return "received";
    if (now - i.publishedAt > this.maxSinceSentMs) return "sent";
    return null;
  }

  // Returns the items dropped to make room.
  add(item) {
    this.items.push({ state: "new", ...item });
    const dropped = [];
    while (this.items.length > this.maxSize) dropped.push(this.items.shift());
    return dropped;
  }

  dropExpired(now) {
    const expired = this.items.filter((i) => (i.expiredBy = this.tooOld(i, now)));
    if (expired.length) this.items = this.items.filter((i) => !i.expiredBy);
    return expired;
  }

  peek() { return this.items[0] ?? null; }
  shift() { return this.items.shift() ?? null; }
  nextToSynth() { return this.items.find((i) => i.state === "new") ?? null; }
  has(item) { return this.items.includes(item); }

  remove(id) {
    const i = this.items.findIndex((x) => x.id === id);
    return i === -1 ? null : this.items.splice(i, 1)[0];
  }

  removeUser(userId) {
    const out = this.items.filter((x) => x.userId === userId);
    this.items = this.items.filter((x) => x.userId !== userId);
    return out;
  }

  clear() {
    const out = this.items;
    this.items = [];
    return out;
  }

  get size() { return this.items.length; }
}
