// Incremental parser for Google's streaming REST responses: a JSON array
// whose elements arrive over time ("[{...},\n{...}"). Each complete element
// is handed to onItem as soon as its closing brace arrives. A plain object
// response (some errors) is handed over once complete.
export class JsonArrayStream {
  constructor(onItem) {
    this.onItem = onItem;
    this.decoder = new TextDecoder("utf-8");
    this.buf = "";
    this.pos = 0;
    this.depth = 0;
    this.inString = false;
    this.escape = false;
    this.start = -1;
    this.items = 0;
  }

  push(chunk) {
    this.buf += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    const s = this.buf;
    for (let i = this.pos; i < s.length; i++) {
      const c = s[i];
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === "\\") this.escape = true;
        else if (c === '"') this.inString = false;
        continue;
      }
      if (c === '"') { this.inString = true; continue; }
      if (c === "{" || c === "[") {
        // The outer "[" of the stream is not an element.
        if (c === "[" && this.depth === 0 && this.start === -1 && !this.sawOuter) { this.sawOuter = true; continue; }
        if (this.depth === 0) this.start = i;
        this.depth++;
      } else if (c === "}" || c === "]") {
        if (this.depth === 0) continue; // closing "]" of the stream
        this.depth--;
        if (this.depth === 0 && this.start !== -1) {
          const text = s.slice(this.start, i + 1);
          this.start = -1;
          this.items++;
          this.onItem(JSON.parse(text));
        }
      }
    }
    // Drop text that is fully handled so the buffer does not grow.
    if (this.start === -1) { this.buf = ""; this.pos = 0; }
    else { this.buf = s.slice(this.start); this.pos = this.buf.length; this.start = 0; }
  }

  end() {
    this.push(this.decoder.decode());
    if (this.depth !== 0) throw new Error("stream ended in the middle of a JSON element");
  }
}
