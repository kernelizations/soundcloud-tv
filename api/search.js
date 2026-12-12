import { json, fail, method, url, rateLimit, clientIp } from "../lib/http.js";
import { search, searchPlaylists } from "../lib/sc.js";

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const params = url(req).searchParams;
  const q = (params.get("q") || "").trim();
  const kind = (params.get("kind") || "tracks").toLowerCase();

  if (!q) return fail(res, "Missing search query", 400);
  if (q.length > 120) return fail(res, "Search query too long", 400);
  if (kind !== "tracks" && kind !== "playlists") return fail(res, "Unknown kind", 400);
  if (!rateLimit(`search:${clientIp(req)}`, 40, 60000)) {
    return fail(res, "Too many searches, give it a minute", 429);
  }

  try {
    if (kind === "playlists") {
      json(res, 200, { query: q, kind, items: await searchPlaylists(q) });
      return;
    }
    json(res, 200, { query: q, kind, items: await search(q) });
  } catch (err) {
    fail(res, `SoundCloud search is unavailable (${err.message})`, 502);
  }
}
