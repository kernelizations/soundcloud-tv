/* Recently played on this room, newest first, deduplicated by track. */

import { json, fail, method, url } from "../lib/http.js";
import { validRoom, readHistory } from "../lib/room.js";

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const room = (url(req).searchParams.get("room") || "").toUpperCase();
  if (!validRoom(room)) return fail(res, "Bad room code", 400);

  json(res, 200, { history: await readHistory(room) });
}
