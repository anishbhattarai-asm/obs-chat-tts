// Corrects the local clock from server Date headers, so "20 s since it was
// sent" is measured against YouTube's publishedAt and not a skewed PC clock.
// Date headers have 1 s resolution, so we keep the median of recent samples.
// Measured 2026-12-23: midpoint estimates from streamList responses ranged
// from -0.2 s to +3.6 s; videos.list and quick responses agreed within 0.5 s.
export class ServerClock {
  constructor({ maxSamples = 9, now = Date.now } = {}) {
    this.samples = [];
    this.maxSamples = maxSamples;
    this.localNow = now;
    this.offsetMs = 0;
  }

  // dateHeader: the Date response header. sentAt/receivedAt: local ms.
  sample(dateHeader, sentAt, receivedAt) {
    const server = Date.parse(dateHeader ?? "");
    if (!Number.isFinite(server)) return;
    // The header is truncated to the second, so its true value is on average
    // half a second later. Google stamps it just before sending the headers,
    // and a streaming response may hold its headers back for seconds, so the
    // stamp is tied to when the headers arrived (less half a round trip),
    // not to the midpoint of the request.
    const halfTrip = Math.min((receivedAt - sentAt) / 2, 150);
    const offset = server + 500 - (receivedAt - halfTrip);
    this.samples.push(offset);
    if (this.samples.length > this.maxSamples) this.samples.shift();
    const s = [...this.samples].sort((a, b) => a - b);
    this.offsetMs = s[s.length >> 1];
  }

  now() {
    return this.localNow() + this.offsetMs;
  }

  get hasSamples() {
    return this.samples.length > 0;
  }
}
