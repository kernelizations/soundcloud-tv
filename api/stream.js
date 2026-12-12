/* Direct playback for the TV's native media element.

   With TRANSCODER_URL set, redirects to the Render transcoder, which serves
   a plain MP3 stream (the only format a 2014 Tizen engine reliably plays).
   Without it, resolves a signed SoundCloud HLS URL server-side (the
   client_id never leaves the server) and redirects the TV to that. */

import { fail, method, url, rateLimit, clientIp } from "../lib/http.js";
import { validRoom } from "../lib/room.js";
import { streamUrl } from "../lib/sc.js";

const TRANSCODER_URL = (process.env.TRANSCODER_URL || "").replace(/\/+$/, "");

export default async function handler(req, res) {
  if (!method(req, res, ["GET"])) return;

  const params = url(req).searchParams;
  const room = (params.get("room") || "").toUpperCase();
  const id = (params.get("id") || "").trim();

  if (!validRoom(room)) return fail(res, "Bad room code", 400);
  if (!/^\d{1,20}$/.test(id)) return fail(res, "Bad track id", 400);
  if (!rateLimit(`stream:${clientIp(req)}`, 60, 60000)) {
    return fail(res, "Slow down", 429);
  }

  if (TRANSCODER_URL) {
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
