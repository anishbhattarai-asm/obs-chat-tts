// Local HTTP server for the OBS page and the control page.
// Bound to 127.0.0.1 only. Every request must carry a localhost Host header
// (blocks DNS rebinding); every write must come from our own origin, as JSON,
// with the per-install token (blocks other websites from driving it), and,
// when the browser says where a request comes from (Sec-Fetch-Site), from
// this site only. Pages get a strict Content Security Policy and never use
// innerHTML for chat.
import http from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const STATIC = {
  "/static/overlay.js": ["overlay.js", "text/javascript; charset=utf-8"],
  "/static/control.js": ["control.js", "text/javascript; charset=utf-8"],
  "/static/style.css": ["style.css", "text/css; charset=utf-8"],
  "/static/settings.js": ["settings.js", "text/javascript; charset=utf-8"],
};
const PAGES = { "/overlay": "overlay.html", "/control": "control.html", "/": "control.html", "/setup": "settings.html", "/settings": "settings.html" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// OBS injects its "Custom CSS" into every browser source as an inline style;
// the overlay draws nothing and shows no chat text, so inline styles are
// allowed there (and only there).
const OVERLAY_CSP = CSP.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");

export function createServer({ host = "127.0.0.1", port, token, publicDir, hub, log = console }) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const clients = { overlay: new Set(), control: new Set() };

  const send = (res, code, body, type = "text/plain; charset=utf-8", extra = {}) => {
    res.writeHead(code, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", ...extra });
    res.end(body);
  };

  const sse = (res, kind, onClose) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Content-Type-Options": "nosniff" });
    res.write("retry: 2000\n\n");
    clients[kind].add(res);
    res.on("close", () => { clients[kind].delete(res); onClose?.(); });
  };

  const broadcast = (kind, data) => {
    const line = `data: ${JSON.stringify(data)}\n\n`;
    for (const res of clients[kind]) res.write(line);
  };

  // One heartbeat comment every 25 s keeps idle connections open; nothing else runs while idle.
  const heartbeat = setInterval(() => { for (const set of Object.values(clients)) for (const res of set) res.write(": hb\n\n"); }, 25000);
  heartbeat.unref();

  // Settings imports can be larger than other requests.
  const readJson = (req, limit = 8192) => new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}")); } catch { reject(new Error("bad json")); } });
    req.on("error", reject);
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host ?? "")) return send(res, 403, "forbidden host");
      const url = new URL(req.url, `http://${req.headers.host}`);
      const path = url.pathname;

      if (req.method === "GET") {
        if (PAGES[path]) {
          const html = readFileSync(join(publicDir, PAGES[path]), "utf8").replace("{{TOKEN}}", token);
          return send(res, 200, html, "text/html; charset=utf-8", { "Content-Security-Policy": path === "/overlay" ? OVERLAY_CSP : CSP, "X-Frame-Options": "DENY" });
        }
        if (STATIC[path]) {
          const [file, type] = STATIC[path];
          return send(res, 200, readFileSync(join(publicDir, file)), type);
        }
        // Lets a second copy recognise the first; reveals nothing private.
        if (path === "/health") return send(res, 200, JSON.stringify(hub.health?.() ?? { app: "obs-chat-tts" }), "application/json");
        if (url.searchParams.get("token") !== token) return send(res, 403, "forbidden");
        if (path === "/events/overlay") {
          sse(res, "overlay", () => hub.overlayDisconnected());
          res.write(`data: ${JSON.stringify({ type: "volume", volume: hub.volume() })}\n\n`);
          hub.overlayConnected();
          return;
        }
        if (path === "/events/control") {
          sse(res, "control");
          res.write(`data: ${JSON.stringify({ type: "state", state: hub.state() })}\n\n`);
          return;
        }
        const m = path.match(/^\/audio\/([A-Za-z0-9._:-]{1,200})$/);
        if (m) {
          const audio = hub.audioFor(decodeURIComponent(m[1]));
          if (!audio) return send(res, 404, "not found");
          // The MP3 exactly as Edge produced it.
          return send(res, 200, audio, "audio/mpeg", { "Content-Length": audio.length });
        }
        return send(res, 404, "not found");
      }

      if (req.method === "POST") {
        const origin = req.headers.origin;
        if (origin && !allowedOrigins.has(origin)) return send(res, 403, "forbidden origin");
        const site = req.headers["sec-fetch-site"];
        if (site && site !== "same-origin" && site !== "none") return send(res, 403, "forbidden site");
        if (req.headers["x-tts-token"] !== token) return send(res, 403, "forbidden");
        if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return send(res, 415, "json only");
        const body = await readJson(req, path === "/api/control" ? 65536 : 8192);
        let result;
        if (path === "/api/overlay") result = await hub.overlay(body);
        else if (path === "/api/control") result = await hub.control(body);
        else if (path === "/api/sample" && hub.sample) {
          // A voice sample for the Setup page, as MP3.
          const r = await hub.sample(body).catch((e) => ({ error: e.message }));
          if (!r?.audio) return send(res, 200, JSON.stringify({ ok: false, error: r?.error ?? "no audio" }), "application/json");
          return send(res, 200, r.audio, "audio/mpeg", { "Content-Length": r.audio.length });
        } else return send(res, 404, "not found");
        return send(res, 200, JSON.stringify(result ?? { ok: true }), "application/json");
      }
      return send(res, 405, "method not allowed");
    } catch (e) {
      log.warn(`http: ${e.message}`);
      if (!res.headersSent) send(res, 400, "bad request");
    }
  });

  return {
    server,
    broadcast,
    clients,
    listen: () => new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, () => resolve(server.address())); }),
    close: () => { clearInterval(heartbeat); for (const set of Object.values(clients)) for (const res of set) res.end(); return new Promise((r) => server.close(r)); },
  };
}
