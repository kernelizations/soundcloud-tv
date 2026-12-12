/* What the TV tells the server: playback position, heartbeats, track ends,
   and widget errors. The TV never mutates the queue itself. */

import { json, fail, method, readJson } from "../lib/http.js";
import { validRoom, advance, writeState } from "../lib/room.js";

function num(value, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(max, Math.round(n)));
}

export default async function handler(req, res) {
  if (!method(req, res, ["POST"])) return;

  const body = await readJson(req);
  const room = String(body.room || "").toUpperCase();
  if (!validRoom(room)) return fail(res, "Bad room code", 400);

  const type = String(body.type || "state");

  if (type === "finished") {
    const result = await advance(room);
    if (result.error) return fail(res, result.error, 409);
    await writeState(room, {
      playing: !result.done,
      position: 0,
      duration: 0,
      seen: Date.now(),
    });
    return json(res, 200, { ok: true, ended: Boolean(result.done) });
  }

  if (type === "error") {
    await writeState(room, {
      playing: false,
      position: num(body.position, 3600000),
      duration: num(body.duration, 3600000),
      error: String(body.message || "Widget error").slice(0, 160),
      seen: Date.now(),
    });
    return json(res, 200, { ok: true });
  }

  await writeState(room, {
    playing: Boolean(body.playing),
    position: num(body.position, 3600000),
    duration: num(body.duration, 3600000),
    seen: Date.now(),
  });
  json(res, 200, { ok: true });
}
