/* Import a SoundCloud profile: its public likes and its public playlists.

   No OAuth: only what a logged-out visitor can already see. */

import { json, fail, method, url, rateLimit, clientIp } from "../lib/http.js";
import { resolveUser, userLikes, userPlaylists } from "../lib/sc.js";

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const q = (url(req).searchParams.get("q") || "").trim();
  if (!q) return fail(res, "Missing profile", 400);
  if (q.length > 200) return fail(res, "Profile link too long", 400);
  if (!rateLimit(`account:${clientIp(req)}`, 12, 60000)) {
    return fail(res, "Slow down", 429);
  }

  try {
    const user = await resolveUser(q);
    const [likes, owned] = await Promise.all([
      userLikes(user.id, 60),
      userPlaylists(user.id, 24),
    ]);

    const seen = {};
    const playlists = [];
    for (const list of owned.concat(likes.playlists)) {
      if (seen[list.id]) continue;
      seen[list.id] = true;
      playlists.push(list);
    }

    json(res, 200, { user, likes: likes.tracks, playlists });
  } catch (err) {
    fail(res, `Could not import that profile (${err.message})`, 404);
  }
}
