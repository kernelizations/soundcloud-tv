import { json, fail, method, readJson, rateLimit, clientIp } from "../lib/http.js";
import {
  validRoom,
  applyCommand,
  readCore,
  readState,
  snapshot,
} from "../lib/room.js";

export default async function handler(req, res) {
  if (!method(req, res, ["POST"])) return;

  const body = await readJson(req);
  const room = String(body.room || "").toUpperCase();
  if (!validRoom(room)) return fail(res, "Bad room code", 400);
  if (!rateLimit(`cmd:${clientIp(req)}`, 90, 60000)) {
    return fail(res, "Too many commands", 429);
  }

  const result = await applyCommand(room, body);
  if (result.error) return fail(res, result.error, 409);

  const [core, state] = await Promise.all([readCore(room), readState(room)]);
  json(res, 200, snapshot(room, core, state));
}
