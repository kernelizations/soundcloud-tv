/* The TV's long poll.

   Holds the request for up to ~18s and returns the moment a command lands.
   Nothing streams, so this survives a serverless host and an ancient
   browser that only understands XMLHttpRequest. */

import { json, fail, method, url } from "../lib/http.js";
import { validRoom, cursor, since as readSince, readCore, readState, snapshot } from "../lib/room.js";

const HOLD_MS = 15000;
const POLL_MS = 1100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const params = url(req).searchParams;
  const room = (params.get("room") || "").toUpperCase();
  if (!validRoom(room)) return fail(res, "Bad room code", 400);

  const from = Math.max(0, Number(params.get("since")) || 0);
  const boot = params.get("boot") === "1";

  // Fresh page: hand back the current snapshot and the cursor, do not
  // replay commands the TV has already executed.
  if (boot) {
    const [core, state, at] = await Promise.all([
      readCore(room),
      readState(room),
      cursor(room),
    ]);
    return json(res, 200, {
      commands: [],
      cursor: at,
      resync: false,
      snapshot: snapshot(room, core, state),
    });
  }

  const started = Date.now();
  while (Date.now() - started < HOLD_MS) {
    const at = await cursor(room);
    if (at > from) {
      const [delta, core, state] = await Promise.all([
        readSince(room, from),
        readCore(room),
        readState(room),
      ]);
      return json(res, 200, { ...delta, snapshot: snapshot(room, core, state) });
    }
    await sleep(POLL_MS);
  }

  json(res, 200, {
    commands: [],
    cursor: from,
    resync: false,
    snapshot: snapshot(room, await readCore(room), await readState(room)),
  });
}
