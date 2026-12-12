/* SoundCloud access, server side only.

   The client_id is scraped from SoundCloud's own asset bundles and never
   leaves this process, so the phone cannot pick it out of the bundle. */

import { kv } from "./store.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const CLIENT_RE = /client_id\s*[:=]\s*"?([A-Za-z0-9]{32})/;
const BUNDLE_RE = /https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s>]+\.js/g;

const TTL = 24 * 60 * 60 * 1000;
const CACHE_KEY = "sc:clientid";

let memo = { id: "", at: 0 };

async function get(url, ms) {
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
  const html = await (await get("https://soundcloud.com/", 9000)).text();
  const urls = Array.from(new Set(html.match(BUNDLE_RE) || [])).slice(0, 14);
  if (!urls.length) throw new Error("no bundles on soundcloud.com");

  // Fetch in small batches and stop at the first hit: the id usually sits
  // in one of the later bundles, and cold starts should stay under a second.
  for (let i = 0; i < urls.length; i += 4) {
    const batch = urls.slice(i, i + 4);
    const bodies = await Promise.all(
      batch.map((u) => get(u, 9000).then((r) => r.text()).catch(() => ""))
    );
    for (const body of bodies) {
      const hit = CLIENT_RE.exec(body);
      if (hit) return hit[1];
    }
  }
  throw new Error("client_id not found in any bundle");
}

export async function clientId(force = false) {
  const override = process.env.SC_CLIENT_ID;
  if (override && /^[A-Za-z0-9]{32}$/.test(override)) return override;

  const now = Date.now();
  if (!force && memo.id && now - memo.at < TTL) return memo.id;

  if (!force) {
    const cached = await kv.get(CACHE_KEY).catch(() => null);
    if (cached && cached.id && now - cached.at < TTL) {
      memo = cached;
      return cached.id;
    }
  }

  const id = await scrape();
  memo = { id, at: now };
  await kv.set(CACHE_KEY, memo, Math.floor(TTL / 1000)).catch(() => {});
  return id;
}

async function api(path) {
  const id = await clientId(false);
  try {
    return await call(path, id);
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      const fresh = await clientId(true);
      return call(path, fresh);
    }
    throw err;
  }
}

async function call(path, id) {
  const joiner = path.includes("?") ? "&" : "?";
  const res = await get(`https://api-v2.soundcloud.com${path}${joiner}client_id=${id}`, 9000);
  return res.json();
}

function art(url) {
  if (typeof url !== "string") return "";
  const https = url.replace(/^http:/, "https:");
  return https.replace(/-large\./, "-t500x500.").replace(/-crop\./, "-t500x500.");
}

export function normalize(raw) {
  if (!raw || !raw.permalink_url) return null;
  const blocked = raw.policy === "BLOCK" || raw.policy === "SNIP";
  return {
    id: String(raw.id || raw.permalink_url),
    url: raw.permalink_url,
    title: String(raw.title || "Untitled").slice(0, 180),
    artist: String((raw.user && raw.user.username) || "SoundCloud").slice(0, 120),
    artwork: art(raw.artwork_url || (raw.user && raw.user.avatar_url)),
    duration: Number(raw.full_duration || raw.duration || 0),
    playable: raw.streamable !== false && !blocked,
  };
}

export async function search(query, limit = 24) {
  const data = await api(
    `/search/tracks?q=${encodeURIComponent(query)}&limit=${limit}&app_locale=en`
  );
  const list = Array.isArray(data.collection) ? data.collection : [];
  return list.map(normalize).filter(Boolean);
}

export async function resolve(input) {
  const raw = await api(`/resolve?url=${encodeURIComponent(input)}`);
  const track = normalize(raw);
  if (!track) throw new Error("not a track");
  return track;
}

/* --- playlists + profiles ------------------------------------------------- */

export function normalizePlaylist(raw) {
  if (!raw || !raw.permalink_url) return null;
  return {
    id: String(raw.id || raw.permalink_url),
    url: raw.permalink_url,
    title: String(raw.title || "Playlist").slice(0, 180),
    artist: String((raw.user && raw.user.username) || "SoundCloud").slice(0, 120),
    artwork: art(raw.artwork_url || (raw.user && raw.user.avatar_url)),
    trackCount: Number(raw.track_count || (raw.tracks && raw.tracks.length) || 0),
    duration: Number(raw.duration || 0),
  };
}

function toPath(href) {
  const parsed = new URL(href);
  return parsed.pathname + parsed.search;
}

/* Walks SoundCloud's linked partitioning a bounded number of pages. */
async function paged(path, pages) {
  const out = [];
  let next = path;
  for (let i = 0; i < pages && next; i += 1) {
    const data = await api(next);
    const list = Array.isArray(data.collection) ? data.collection : [];
    out.push.apply(out, list);
    next = data.next_href ? toPath(data.next_href) : null;
  }
  return out;
}

export async function searchPlaylists(query, limit = 20) {
  const data = await api(
    `/search/playlists?q=${encodeURIComponent(query)}&limit=${limit}&app_locale=en`
  );
  return (data.collection || []).map(normalizePlaylist).filter(Boolean);
}

export async function resolveUser(input) {
  let target = String(input || "").trim();
  if (!target) throw new Error("empty profile");
  if (target.charAt(0) === "@") target = target.slice(1);
  if (!/^https?:\/\//i.test(target)) {
    target = "https://soundcloud.com/" + target.replace(/^\/+/, "");
  }

  const raw = await api(`/resolve?url=${encodeURIComponent(target)}`);
  if (!raw || raw.kind !== "user") throw new Error("not a profile link");

  return {
    id: String(raw.id),
    username: String(raw.username || "").slice(0, 80),
    name: String(raw.full_name || raw.username || "").slice(0, 120),
    avatar: art(raw.avatar_url),
    permalink: raw.permalink_url || target,
    trackCount: Number(raw.track_count || 0),
    followers: Number(raw.followers_count || 0),
  };
}

export async function userLikes(userId, max = 60) {
  const items = await paged(`/users/${userId}/likes?limit=50&linked_partitioning=1`, 2);
  const tracks = [];
  const playlists = [];

  // A like is a wrapper: either {track} or {playlist}.
  for (const item of items) {
    if (item && item.track) {
      const track = normalize(item.track);
      if (track) tracks.push(track);
    } else if (item && item.playlist) {
      const list = normalizePlaylist(item.playlist);
      if (list) playlists.push(list);
    }
  }

  return { tracks: tracks.slice(0, max), playlists: playlists.slice(0, 24) };
}

export async function userPlaylists(userId, max = 24) {
  const list = await paged(`/users/${userId}/playlists?limit=24&linked_partitioning=1`, 1);
  return list.map(normalizePlaylist).filter(Boolean).slice(0, max);
}

/* Resolves a signed, directly playable stream URL for a track.
   api-v2 no longer exposes a plain /stream endpoint; each track carries
   transcodings, and resolving one returns a signed playlist/file URL.
   Progressive MP3 is preferred when offered, otherwise HLS. */
export async function streamUrl(trackId) {
  const raw = await api(`/tracks/${trackId}`);
  if (!raw || raw.streamable === false || raw.policy === "BLOCK" || raw.policy === "SNIP") {
    throw new Error("not streamable");
  }

  const list = (raw.media && raw.media.transcodings) || [];
  const progressive = list.find((t) => t.format && t.format.protocol === "progressive");
  const transcoding = progressive || list.find((t) => t.format && t.format.protocol === "hls") || list[0];
  if (!transcoding || !transcoding.url) throw new Error("no transcoding");

  const signed = await api(new URL(transcoding.url).pathname + new URL(transcoding.url).search);
  const url = signed && signed.url ? String(signed.url) : "";
  if (!/^https:\/\/[A-Za-z0-9.-]+\.media-streaming\.soundcloud\.cloud\//.test(url)) {
    throw new Error("unexpected stream host");
  }
  return url;
}

export async function playlist(inputUrlOrId) {
  const key = String(inputUrlOrId || "").trim();

  // api-v2 serves the whole track list on the playlist itself; there is no
  // /playlists/:id/tracks endpoint.
  const raw = /^\d+$/.test(key)
    ? await api(`/playlists/${key}`)
    : await api(`/resolve?url=${encodeURIComponent(key)}`);

  if (!raw || raw.kind !== "playlist") throw new Error("not a playlist");

  const meta = normalizePlaylist(raw);
  if (!meta) throw new Error("playlist not found");

  const tracks = (raw.tracks || []).map(normalize).filter(Boolean).slice(0, 200);
  return { playlist: meta, tracks };
}

