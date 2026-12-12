import { json, fail, method, url, rateLimit, clientIp } from "../lib/http.js";
import { playlist } from "../lib/sc.js";

const ALLOWED_URL = /^https?:\/\/(www\.|m\.)?soundcloud\.com\/[A-Za-z0-9_\-./%]+$/;

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const params = url(req).searchParams;
  const id = (params.get("id") || "").trim();
  const link = (params.get("url") || "").trim();

  let key = "";
  if (/^\d{1,20}$/.test(id)) key = id;
  else if (link && link.length <= 300 && ALLOWED_URL.test(link)) key = link;

  if (!key) return fail(res, "Missing playlist", 400);
  if (!rateLimit(`playlist:${clientIp(req)}`, 30, 60000)) {
    return fail(res, "Slow down", 429);
  }

  try {
    json(res, 200, await playlist(key));
  } catch (err) {
    fail(res, `Could not open that playlist (${err.message})`, 404);
  }
}
