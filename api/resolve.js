import { json, fail, method, url, rateLimit, clientIp } from "../lib/http.js";
import { resolve } from "../lib/sc.js";

const ALLOWED = /^https?:\/\/(www\.|m\.|on\.)?soundcloud\.com\/.+$/i;

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const raw = (url(req).searchParams.get("url") || "").trim();
  if (!raw) return fail(res, "Missing url", 400);
  if (raw.length > 300 || !ALLOWED.test(raw)) {
    return fail(res, "That is not a SoundCloud link", 400);
  }
  if (!rateLimit(`resolve:${clientIp(req)}`, 20, 60000)) {
    return fail(res, "Slow down", 429);
  }

  try {
    json(res, 200, { track: await resolve(raw) });
  } catch (err) {
    fail(res, `Could not resolve that link (${err.message})`, 404);
  }
}
