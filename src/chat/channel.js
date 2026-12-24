// Turns a channel URL, @handle or channel ID into a channel ID, for adding a
// regular who is not in chat right now. One channels.list call (1 unit),
// done once: the result is saved in data/regulars.json.
import { redact } from "../util/env.js";

const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE = /^@[\p{L}\p{M}\p{N}._-]{3,30}$/u;

// Returns { kind: "id" | "handle" | "username", value } or { kind: "bad", detail }.
export function parseChannelRef(input) {
  const s = String(input ?? "").trim();
  if (CHANNEL_ID.test(s)) return { kind: "id", value: s };
  if (HANDLE.test(s)) return { kind: "handle", value: s };
  let url = null;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return { kind: "bad", detail: "enter a channel URL, an @handle or a channel ID" };
  }
  if (!/(^|\.)youtube\.com$/i.test(url.hostname)) return { kind: "bad", detail: "enter a youtube.com channel URL, an @handle or a channel ID" };
  const [first, second] = url.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  if (first === "channel" && CHANNEL_ID.test(second ?? "")) return { kind: "id", value: second };
  if (first && HANDLE.test(first)) return { kind: "handle", value: first };
  if (first === "user" && /^[A-Za-z0-9]{1,40}$/.test(second ?? "")) return { kind: "username", value: second };
  if (first === "c") return { kind: "bad", detail: "custom /c/ URLs cannot be looked up; use the channel's @handle instead" };
  return { kind: "bad", detail: "that does not look like a channel URL; open the channel and copy its address, or its @handle" };
}

// Looks the channel up. Returns { channelId, name, handle }; throws with a
// readable message. The API key goes in a header, never in the URL or a log.
// kind "lookup-id" asks YouTube for the name of a known channel ID.
export async function lookupChannel(ref, { apiKey, quota, fetchImpl = fetch, timeoutMs = 8000 }) {
  if (ref.kind === "id") return { channelId: ref.value, name: "", handle: "" };
  if (!apiKey) throw new Error("No API key is saved yet, so the channel cannot be looked up. Add your key first (the API key step).");
  if (quota && !quota.canSpend(1)) throw new Error("today's YouTube quota budget is used up");
  const params = { part: "snippet", [ref.kind === "handle" ? "forHandle" : ref.kind === "lookup-id" ? "id" : "forUsername"]: ref.value };
  let res;
  try {
    res = await fetchImpl(`https://www.googleapis.com/youtube/v3/channels?${new URLSearchParams(params)}`, { headers: { "X-Goog-Api-Key": apiKey, Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`could not reach YouTube: ${redact(e.message, apiKey)}`);
  }
  quota?.spend(1);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`YouTube said: ${redact(body?.error?.message ?? `HTTP ${res.status}`, apiKey)}`);
  const item = body?.items?.[0];
  if (!item || !CHANNEL_ID.test(item.id ?? "")) throw new Error(`no channel found for ${ref.value}`);
  return { channelId: item.id, name: String(item.snippet?.title ?? "").slice(0, 100), handle: String(item.snippet?.customUrl ?? "").slice(0, 60) };
}
