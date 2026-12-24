// Makes the README's animated GIF from PNG screenshots, with no other tools.
//   node scripts/make-gif.mjs <out.gif> <delayMs> <frame1.png> [frame2.png ...]
// A frame may be written as file.png:1500 for its own delay. Frames are
// cropped to the first frame's size (or --crop=WxH). Only the part of each
// frame that changed is stored, so a mostly still page stays small.
import { readFileSync, writeFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let p = 8, w, h, depth, type, interlace;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const kind = buf.toString("ascii", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (kind === "IHDR") [w, h, depth, type, interlace] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9], data[12]];
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : 0;
  if (!bpp || depth !== 8 || interlace) throw new Error("only 8-bit RGB or RGBA PNGs without interlacing");
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const rgb = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride);
  let cur = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 3; rgb[o] = cur[x * bpp]; rgb[o + 1] = cur[x * bpp + 1]; rgb[o + 2] = cur[x * bpp + 2]; }
    [prev, cur] = [cur, prev];
  }
  return { w, h, rgb };
}

function crop(img, w, h) {
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) img.rgb.copy(out, y * w * 3, y * img.w * 3, y * img.w * 3 + w * 3);
  return out;
}

// LZW as GIF expects it (the classic compress algorithm's code sizes).
function lzw(pixels, minCode = 8) {
  const clearCode = 1 << minCode, eoi = clearCode + 1, initBits = minCode + 1;
  let nBits = initBits, maxcode = (1 << nBits) - 1, freeEnt = clearCode + 2, clearFlg = false;
  let dict = new Map();
  const out = [];
  let acc = 0, accBits = 0;
  const output = (code) => {
    acc |= code << accBits;
    accBits += nBits;
    while (accBits >= 8) { out.push(acc & 0xff); acc >>>= 8; accBits -= 8; }
    if (freeEnt > maxcode || clearFlg) {
      if (clearFlg) { nBits = initBits; maxcode = (1 << nBits) - 1; clearFlg = false; }
      else { nBits++; maxcode = nBits === 12 ? 4096 : (1 << nBits) - 1; }
    }
  };
  output(clearCode);
  let ent = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const c = pixels[i];
    const key = (ent << 8) | c;
    const v = dict.get(key);
    if (v !== undefined) { ent = v; continue; }
    output(ent);
    ent = c;
    if (freeEnt < 4096) dict.set(key, freeEnt++);
    else { dict = new Map(); freeEnt = clearCode + 2; clearFlg = true; output(clearCode); }
  }
  output(ent);
  output(eoi);
  if (accBits > 0) out.push(acc & 0xff);
  return Buffer.from(out);
}

const subBlocks = (data) => {
  const parts = [];
  for (let i = 0; i < data.length; i += 255) { const chunk = data.subarray(i, i + 255); parts.push(Buffer.from([chunk.length]), chunk); }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
};

export function makeGif(frames, w, h) {
  // Palette: the 255 most common colours (5 bits per channel); index 0 is
  // "unchanged" (transparent) in every frame after the first.
  const sums = new Map();
  for (const f of frames) for (let i = 0; i < f.rgb.length; i += 3) {
    const k = ((f.rgb[i] >> 3) << 10) | ((f.rgb[i + 1] >> 3) << 5) | (f.rgb[i + 2] >> 3);
    const s = sums.get(k) ?? [0, 0, 0, 0];
    s[0] += f.rgb[i]; s[1] += f.rgb[i + 1]; s[2] += f.rgb[i + 2]; s[3]++;
    sums.set(k, s);
  }
  const top = [...sums.values()].sort((a, b) => b[3] - a[3]).slice(0, 255).map((s) => [Math.round(s[0] / s[3]), Math.round(s[1] / s[3]), Math.round(s[2] / s[3])]);
  const palette = [[0, 0, 0], ...top];
  while (palette.length < 256) palette.push([0, 0, 0]);
  const nearest = new Map();
  const index = (r, g, b) => {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let v = nearest.get(k);
    if (v === undefined) {
      let best = 1, bd = Infinity;
      for (let i = 1; i <= top.length; i++) { const [pr, pg, pb] = palette[i]; const d = (pr - r) ** 2 * 3 + (pg - g) ** 2 * 4 + (pb - b) ** 2 * 2; if (d < bd) { bd = d; best = i; } }
      nearest.set(k, (v = best));
    }
    return v;
  };
  const parts = [];
  const head = Buffer.alloc(13);
  head.write("GIF89a", 0, "ascii");
  head.writeUInt16LE(w, 6);
  head.writeUInt16LE(h, 8);
  head[10] = 0xf7;
  parts.push(head, Buffer.from(palette.flat()));
  parts.push(Buffer.from([0x21, 0xff, 0x0b]), Buffer.from("NETSCAPE2.0", "ascii"), Buffer.from([3, 1, 0, 0, 0]));
  let prev = null;
  for (const f of frames) {
    const idx = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < idx.length; i++, j += 3) idx[i] = index(f.rgb[j], f.rgb[j + 1], f.rgb[j + 2]);
    let [x0, y0, x1, y1] = [0, 0, w - 1, h - 1];
    if (prev) {
      [x0, y0, x1, y1] = [w, h, -1, -1];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (idx[y * w + x] !== prev[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) [x0, y0, x1, y1] = [0, 0, 0, 0];
    }
    const fw = x1 - x0 + 1, fh = y1 - y0 + 1;
    const sub = new Uint8Array(fw * fh);
    for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
      const i = (y + y0) * w + x + x0;
      sub[y * fw + x] = prev && idx[i] === prev[i] ? 0 : idx[i];
    }
    const gce = Buffer.from([0x21, 0xf9, 4, (1 << 2) | (prev ? 1 : 0), 0, 0, 0, 0]);
    gce.writeUInt16LE(Math.round(f.delay / 10), 4);
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(x0, 1);
    desc.writeUInt16LE(y0, 3);
    desc.writeUInt16LE(fw, 5);
    desc.writeUInt16LE(fh, 7);
    parts.push(gce, desc, Buffer.from([8]), subBlocks(lzw(sub)));
    prev = idx;
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

if (process.argv[1]?.endsWith("make-gif.mjs")) {
  const args = process.argv.slice(2);
  const cropArg = args.find((a) => a.startsWith("--crop="));
  const [out, delay, ...files] = args.filter((a) => !a.startsWith("--"));
  const frames = files.map((spec) => { const m = spec.match(/^(.*\.png)(?::(\d+))?$/i); return { img: decodePng(readFileSync(m[1])), delay: Number(m[2] ?? delay) }; });
  const [w, h] = cropArg ? cropArg.slice(7).split("x").map(Number) : [frames[0].img.w, frames[0].img.h];
  const gif = makeGif(frames.map((f) => ({ rgb: crop(f.img, w, h), delay: f.delay })), w, h);
  writeFileSync(out, gif);
  console.log(`${out}: ${frames.length} frames, ${w}x${h}, ${(gif.length / 1024).toFixed(0)} KB`);
}
