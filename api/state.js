import { json, fail, method, url } from "../lib/http.js";
import { validRoom, readCore, readState, snapshot } from "../lib/room.js";

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const room = (url(req).searchParams.get("room") || "").toUpperCase();
  if (!validRoom(room)) return fail(res, "Bad room code", 400);

  const [core, state] = await Promise.all([readCore(room), readState(room)]);
  json(res, 200, snapshot(room, core, state));
}
