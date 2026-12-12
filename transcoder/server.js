/* SoundCloud TV transcoder.
 *
 * Old Tizen browsers cannot play SoundCloud's HLS-only streams. This tiny
 * always-on service resolves a track's signed HLS playlist server-side and
 * transcodes it to a complete MP3 file with ffmpeg, then serves the file
 * with Content-Length and byte-range support — the shape old media engines
 * expect (a live chunked transcode stream gets abandoned by Tizen).
 *
 *   GET /health          -> { ok, streams, clientId, v }
 *   GET /stream/:trackId -> audio/mpeg (full file, Range supported)
 *
 * Encoded files are cached in memory (bounded), so replays start instantly.
 * The SoundCloud client_id is scraped from soundcloud.com bundles, kept in
 * memory only, and never appears in a response.
 */

import http from "node:http";
import { spawn } from "node:child_process";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const CLIENT_RE = /client_id\s*[:=]\s*"?([A-Za-z0-9]{32})/;
const BUNDLE_RE = /https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s>]+\.js/g;
const TTL = 24 * 60 * 60 * 1000;
const VERSION = 2;

const PORT = Number(process.env.PORT || 10000);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const MAX_STREAMS = Math.max(1, Number(process.env.MAX_STREAMS || 2) || 2);
const MAX_CACHE_BYTES = Math.max(8, Number(process.env.MAX_CACHE_MB || 128) || 128) * 1024 * 1024;
const MAX_FILE_BYTES = 200 * 1024 * 1024;

let memo = { id: "", at: 0 };
let active = 0;
const cache = new Map(); // trackId -> { buf, bytes }
let cacheBytes = 0;
const pending = new Map(); // trackId -> Promise<Buffer>

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

/* --- SoundCloud access ------------------------------------------------------ */

async function getText(url, ms = 12000) {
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
  const res = await getText(`https://api-v2.soundcloud.com${path}${joiner}client_id=${id}`);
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

/* --- transcoding ------------------------------------------------------------ */

function transcodeToBuffer(stream, trackId) {
  return new Promise((resolve, reject) => {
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
    const chunks = [];
    let bytes = 0;
    let stderrTail = "";

    const timer = setTimeout(() => {
      try { ffmpeg.kill("SIGKILL"); } catch {}
      reject(new Error("transcode timeout"));
    }, 20 * 60 * 1000);
    if (timer.unref) timer.unref();

    ffmpeg.stderr.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
    });
    ffmpeg.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_FILE_BYTES) {
        try { ffmpeg.kill("SIGKILL"); } catch {}
        reject(new Error("transcoded file too large"));
        return;
      }
      chunks.push(chunk);
    });
    ffmpeg.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ffmpeg.on("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && bytes > 0) resolve(Buffer.concat(chunks, bytes));
      else reject(new Error(`ffmpeg exit ${code}: ${stderrTail.slice(-300)}`));
    });

    log(`stream ${trackId} transcoding "${stream.title}"`);
  });
}

function cacheGet(trackId) {
  const hit = cache.get(trackId);
  if (!hit) return null;
  cache.delete(trackId);
  cache.set(trackId, hit); // LRU refresh
  return hit.buf;
}

function cachePut(trackId, buf) {
  if (buf.length > MAX_CACHE_BYTES) return;
  const existing = cache.get(trackId);
  if (existing) {
    cacheBytes -= existing.buf.length;
    cache.delete(trackId);
  }
  while (cacheBytes + buf.length > MAX_CACHE_BYTES && cache.size) {
    const [oldestId, oldest] = cache.entries().next().value;
    cache.delete(oldestId);
    cacheBytes -= oldest.buf.length;
    log("cache evict", oldestId);
  }
  cache.set(trackId, { buf });
  cacheBytes += buf.length;
}

async function getMp3(trackId) {
  const cached = cacheGet(trackId);
  if (cached) return cached;

  if (pending.has(trackId)) return pending.get(trackId);

  const job = (async () => {
    const stream = await resolveStream(trackId);
    const buf = await transcodeToBuffer(stream, trackId);
    cachePut(trackId, buf);
    log(`stream ${trackId} ready ${(buf.length / 1048576).toFixed(1)}MB`);
    return buf;
  })();

  pending.set(trackId, job);
  try {
    return await job;
  } finally {
    pending.delete(trackId);
  }
}

/* --- HTTP ------------------------------------------------------------------- */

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

function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return "invalid";
  let start;
  let end;
  if (match[1] === "" && match[2] === "") return "invalid";
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return "unsatisfiable";
  }
  return { start, end };
}

async function handleStream(req, res, trackId) {
  if (!/^\d{1,20}$/.test(trackId)) {
    return sendJson(res, 400, { error: "Bad track id" });
  }

  let buf = cacheGet(trackId);
  if (!buf) {
    if (active >= MAX_STREAMS) {
      res.setHeader("Retry-After", "10");
      return sendJson(res, 503, { error: "Transcoder busy, try again in a few seconds" });
    }
    active += 1;
    try {
      buf = await getMp3(trackId);
    } catch (err) {
      log("transcode failed", trackId, err.message);
      return sendJson(res, 404, { error: `No playable stream (${err.message})` });
    } finally {
      active = Math.max(0, active - 1);
    }
  }

  const size = buf.length;
  const range = parseRange(req.headers.range, size);

  if (range === "invalid" || range === "unsatisfiable") {
    res.writeHead(416, {
      "Content-Range": `bytes */${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": 0,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end();
  }

  if (range) {
    const slice = buf.subarray(range.start, range.end + 1);
    res.writeHead(206, {
      "Content-Type": "audio/mpeg",
      "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": slice.length,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(slice);
  }

  res.writeHead(200, {
    "Content-Type": "audio/mpeg",
    "Accept-Ranges": "bytes",
    "Content-Length": size,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(buf);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Range",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
    });
    return res.end();
  }

  if (path === "/health") {
    return sendJson(res, 200, {
      ok: true,
      v: VERSION,
      streams: active,
      maxStreams: MAX_STREAMS,
      cached: cache.size,
      clientId: memo.id ? memo.id.slice(0, 6) + "..." : "none",
    });
  }

  const match = path.match(/^\/stream\/(\d{1,20})(?:\.mp3)?\/?$/);
  if (match && req.method === "GET") {
    return handleStream(req, res, match[1]);
  }
  if (match && req.method === "HEAD") {
    res.writeHead(200, {
      "Content-Type": "audio/mpeg",
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end();
  }

  if (path === "/") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("soundcloud-tv transcoder: GET /stream/:trackId, GET /health\n");
  }

  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  log(`transcoder v${VERSION} listening on ${PORT}, ffmpeg=${FFMPEG}, maxStreams=${MAX_STREAMS}`);
  clientId(false).catch((err) => log("initial client_id scrape failed:", err.message));
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    log(signal, "shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
