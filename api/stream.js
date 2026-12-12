/* Direct playback for the TV's native media element.

   Default: with TRANSCODER_URL set, redirects to the Render transcoder,
   which serves a plain MP3 file. Without it (or with ?format=hls), resolves
   a signed SoundCloud HLS playlist server-side (the client_id never leaves
   the server) and redirects the TV to that. The hls form exists so the MSE
   and native-HLS paths still receive a playlist when a transcoder is set. */

import { fail, method, url, rateLimit, clientIp } from "../lib/http.js";
import { validRoom } from "../lib/room.js";
import { streamUrl } from "../lib/sc.js";

const TRANSCODER_URL = (process.env.TRANSCODER_URL || "").replace(/\/+$/, "");

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const params = url(req).searchParams;
  const room = (params.get("room") || "").toUpperCase();
  const id = (params.get("id") || "").trim();
  const format = (params.get("format") || "mp3").toLowerCase();

  if (!validRoom(room)) return fail(res, "Bad room code", 400);
  if (!/^\d{1,20}$/.test(id)) return fail(res, "Bad track id", 400);
  if (format !== "mp3" && format !== "hls") return fail(res, "Bad format", 400);
  if (!rateLimit(`stream:${clientIp(req)}`, 60, 60000)) {
    return fail(res, "Slow down", 429);
  }

  if (TRANSCODER_URL && format !== "hls") {
    res.writeHead(302, {
      Location: `${TRANSCODER_URL}/stream/${id}.mp3`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    return res.end();
  }

  try {
    const target = await streamUrl(id);
    res.writeHead(302, {
      Location: target,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    res.end();
  } catch (err) {
    fail(res, `No playable stream (${err.message})`, 404);
  }
}
