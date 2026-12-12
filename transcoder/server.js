/* SoundCloud TV transcoder.
 *
 * Old Tizen browsers cannot play SoundCloud's HLS-only streams and have no
 * usable MSE audio path. This tiny always-on service resolves a track's
 * signed HLS playlist server-side and transcodes it to a plain MP3 stream
 * with ffmpeg, so the TV only ever needs <audio src="...mp3">.
 *
 *   GET /health          -> { ok, streams, clientId }
 *   GET /stream/:trackId -> audio/mpeg (ffmpeg stdout -> response)
 *
 * The SoundCloud client_id is scraped from soundcloud.com bundles and kept
 * in memory only; it never appears in a response.
 */

import http from "node:http";
import { spawn } from "node:child_process";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const CLIENT_RE = /client_id\s*[:=]\s*"?([A-Za-z0-9]{32})/;
const BUNDLE_RE = /https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s>]+\.js/g;
const TTL = 24 * 60 * 60 * 1000;

const PORT = Number(process.env.PORT || 10000);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const MAX_STREAMS = Math.max(1, Number(process.env.MAX_STREAMS || 2) || 2);
const STREAM_TIMEOUT_MS = 30 * 60 * 1000;

let memo = { id: "", at: 0 };
let active = 0;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

async function getText(url, ms = 9000) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json,text/html" },
    signal: AbortSignal.timeout(ms),
    cache: "no-store",
  });
  if (!res.ok) {
    const err = new Error(`soundcloud ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

async function scrape() {
  const html = await (await getText("https://soundcloud.com/")).text();
  const urls = [...new Set(html.match(BUNDLE_RE) || [])].slice(0, 14);
  if (!urls.length) throw new Error("no bundles on soundcloud.com");

  for (let i = 0; i < urls.length; i += 4) {
    const bodies = await Promise.all(
      urls.slice(i, i + 4).map((u) => getText(u).then((r) => r.text()).catch(() => ""))
    );
    for (const body of bodies) {
      const hit = CLIENT_RE.exec(body);
      if (hit) return hit[1];
    }
  }
  throw new Error("client_id not found");
}

async function clientId(force = false) {
  const override = process.env.SC_CLIENT_ID;
  if (override && /^[A-Za-z0-9]{32}$/.test(override)) return override;

  const now = Date.now();
  if (!force && memo.id && now - memo.at < TTL) return memo.id;

  const id = await scrape();
  memo = { id, at: now };
  log("client_id scraped:", id.slice(0, 6) + "...");
  return id;
}

async function callApi(path, id) {
  const joiner = path.includes("?") ? "&" : "?";
  const res = await getText(
    `https://api-v2.soundcloud.com${path}${joiner}client_id=${id}`
  );
  return res.json();
}

async function api(path) {
  try {
    return await callApi(path, await clientId(false));
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      return callApi(path, await clientId(true));
    }
    throw err;
  }
}

async function resolveStream(trackId) {
  const raw = await api(`/tracks/${trackId}`);
  if (!raw || raw.streamable === false || raw.policy === "BLOCK" || raw.policy === "SNIP") {
    throw new Error("not streamable");
  }

  const list = (raw.media && raw.media.transcodings) || [];
  const transcoding =
    list.find((t) => t.format && t.format.protocol === "progressive") ||
    list.find((t) => t.format && t.format.protocol === "hls") ||
    list[0];
  if (!transcoding || !transcoding.url) throw new Error("no transcoding");

  const parsed = new URL(transcoding.url);
  const signed = await api(parsed.pathname + parsed.search);
  const url = signed && signed.url ? String(signed.url) : "";
  if (!/^https:\/\/[A-Za-z0-9.-]+\.media-streaming\.soundcloud\.cloud\//.test(url)) {
    throw new Error("unexpected stream host");
  }

  return {
    url,
    title: String(raw.title || "SoundCloud").slice(0, 120),
    artist: String((raw.user && raw.user.username) || "").slice(0, 80),
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(payload);
}

async function handleStream(req, res, trackId) {
  if (!/^\d{1,20}$/.test(trackId)) {
    return sendJson(res, 400, { error: "Bad track id" });
  }
  if (active >= MAX_STREAMS) {
    res.setHeader("Retry-After", "10");
    return sendJson(res, 503, { error: "Transcoder busy, try again in a few seconds" });
  }

  let stream;
  try {
    stream = await resolveStream(trackId);
  } catch (err) {
    log("resolve failed", trackId, err.message);
    return sendJson(res, 404, { error: `No playable stream (${err.message})` });
  }

  active += 1;
  log(`stream ${trackId} started (active=${active})`);

  const args = [
    "-hide_banner",
    "-loglevel", "error",
    "-user_agent", UA,
    "-i", stream.url,
    "-vn",
    "-acodec", "libmp3lame",
    "-b:a", "128k",
    "-metadata", `title=${stream.title}`,
    "-metadata", `artist=${stream.artist}`,
    "-f", "mp3",
    "pipe:1",
  ];

  const ffmpeg = spawn(FFMPEG, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderrTail = "";
  let headersSent = false;
  let finished = false;

  const timer = setTimeout(() => {
    log(`stream ${trackId} timeout, killing ffmpeg`);
    try { ffmpeg.kill("SIGTERM"); } catch {}
  }, STREAM_TIMEOUT_MS);

  function cleanup() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    active = Math.max(0, active - 1);
    log(`stream ${trackId} ended (active=${active})`);
  }

  ffmpeg.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-2000);
  });

  ffmpeg.on("error", (err) => {
    log("ffmpeg spawn error", err.message);
    cleanup();
    if (!headersSent) sendJson(res, 502, { error: "Transcoder failed to start" });
    else res.destroy();
  });

  ffmpeg.on("exit", (code, signal) => {
    cleanup();
    if (!headersSent && code !== 0) {
      log("ffmpeg failed early", code, signal, stderrTail.slice(-300));
      sendJson(res, 502, { error: "Transcode failed" });
    }
  });

  ffmpeg.stdout.once("data", () => {
    if (headersSent) return;
    headersSent = true;
    res.writeHead(200, {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Accept-Ranges": "none",
    });
  });
  ffmpeg.stdout.pipe(res);

  res.on("close", () => {
    if (ffmpeg.exitCode === null) {
      try { ffmpeg.kill("SIGTERM"); } catch {}
    }
    cleanup();
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    return res.end();
  }

  if (path === "/health") {
    return sendJson(res, 200, {
      ok: true,
      streams: active,
      maxStreams: MAX_STREAMS,
      clientId: memo.id ? memo.id.slice(0, 6) + "..." : "none",
    });
  }

  const match = path.match(/^\/stream\/(\d{1,20})(?:\.mp3)?\/?$/);
  if (match && (req.method === "GET" || req.method === "HEAD")) {
    if (req.method === "HEAD") {
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
      return res.end();
    }
    return handleStream(req, res, match[1]);
  }

  if (path === "/") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("soundcloud-tv transcoder: GET /stream/:trackId, GET /health\n");
  }

  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  log(`transcoder listening on ${PORT}, ffmpeg=${FFMPEG}, maxStreams=${MAX_STREAMS}`);
  clientId(false).catch((err) => log("initial client_id scrape failed:", err.message));
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log(signal, "shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
