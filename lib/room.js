/* Room model: the server owns the queue, the TV only executes.

   Keyed by a 4-character room code. That code is the only secret in the
   app, which is why it is generated from an unambiguous alphabet and why
   every write is validated on this side. */

import { kv } from "./store.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
const TTL = 60 * 60 * 8;

export const key = {
  seq: (room) => `r:${room}:seq`,
  cmd: (room) => `r:${room}:cmd`,
  core: (room) => `r:${room}:core`,
  state: (room) => `r:${room}:state`,
  hist: (room) => `r:${room}:hist`,
};

export function newRoom() {
  let out = "";
  for (let i = 0; i < 4; i += 1) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

export function validRoom(room) {
  return typeof room === "string" && ROOM_RE.test(room);
}

export function emptyCore() {
  return {
    queue: [],
    index: 0,
    volume: 70,
    muted: false,
    paused: true,
    track: null,
    updatedAt: Date.now(),
  };
}

/* --- track validation ---------------------------------------------------- */

const HOSTS = /^https:\/\/(www\.)?soundcloud\.com\/[A-Za-z0-9_\-./%]+$/;
const ART = /^https:\/\/i\d\.sndcdn\.com\/[A-Za-z0-9_\-./%]+$/;

function clip(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function cleanTrack(input) {
  if (!input || typeof input !== "object") return null;
  const url = clip(input.url, 400);
  const title = clip(input.title, 180);
  if (!HOSTS.test(url) || !title) return null;

  const duration = Number(input.duration);
  const artwork = clip(input.artwork, 400);

  return {
    id: clip(input.id, 80) || url,
    url,
    title,
    artist: clip(input.artist, 120) || "SoundCloud",
    artwork: ART.test(artwork) ? artwork : "",
    duration: Number.isFinite(duration) ? Math.max(0, Math.min(28800000, Math.round(duration))) : 0,
  };
}

function cleanQueue(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const item of input.slice(0, 200)) {
    const track = cleanTrack(item);
    if (track) out.push(track);
  }
  return out;
}

/* --- core ---------------------------------------------------------------- */

export async function readCore(room) {
  return (await kv.get(key.core(room))) || emptyCore();
}

export async function writeCore(room, core) {
  core.updatedAt = Date.now();
  await kv.set(key.core(room), core, TTL);
}

export async function readState(room) {
  return (await kv.get(key.state(room))) || null;
}

export async function writeState(room, state) {
  await kv.set(key.state(room), state, 600);
}

/* Appends a widget instruction for the TV. Every command bumps the
   sequence so a polling TV can ask for "everything after N". */
async function emit(room, command) {
  const seq = await kv.incr(key.seq(room), TTL);
  await kv.push(key.cmd(room), { seq, ...command, at: Date.now() }, 60, TTL);
  return seq;
}

export async function cursor(room) {
  return Number(await kv.get(key.seq(room))) || 0;
}

export async function since(room, from) {
  const all = await kv.list(key.cmd(room));
  // If the cursor fell behind the retained window, the TV must resync.
  const oldest = all.length ? all[0].seq : 0;
  const gap = from > 0 && all.length > 0 && from < oldest - 1;
  return {
    commands: all.filter((c) => c.seq > from),
    cursor: all.length ? all[all.length - 1].seq : from,
    resync: gap,
  };
}

export function snapshot(room, core, state) {
  const seen = state && state.seen ? state.seen : 0;
  return {
    room,
    queueLength: core.queue.length,
    index: core.index,
    track: core.track,
    paused: core.paused,
    volume: core.volume,
    muted: core.muted,
    position: state ? state.position || 0 : 0,
    duration: state ? state.duration || 0 : core.track ? core.track.duration : 0,
    playing: state ? Boolean(state.playing) : false,
    error: state && state.error ? state.error : "",
    tvPlaying: state ? Boolean(state.playing) : false,
    tvOnline: Date.now() - seen < 15000,
    transcoderUrl: (process.env.TRANSCODER_URL || "").replace(/\/+$/, ""),
    updatedAt: Date.now(),
  };
}

/* --- play history -------------------------------------------------------- */

export async function recordHistory(room, track) {
  if (!track || !track.url) return;
  await kv.push(key.hist(room), track, 60, TTL);
}

export async function readHistory(room) {
  const all = await kv.list(key.hist(room));
  const seen = {};
  const out = [];

  for (let i = all.length - 1; i >= 0; i -= 1) {
    const track = all[i];
    if (!track || !track.url || seen[track.url]) continue;
    seen[track.url] = true;
    out.push(track);
    if (out.length >= 40) break;
  }
  return out;
}

/* --- commands ------------------------------------------------------------ */

/* Returns { ok, error } after applying a phone (or TV) command. */
export async function applyCommand(room, input) {
  const type = String(input && input.type ? input.type : "").slice(0, 24);
  const core = await readCore(room);

  if (type === "play") {
    const queue = cleanQueue(input.queue);
    if (!queue || !queue.length) return { error: "Nothing to play" };
    let index = Number(input.index);
    if (!Number.isInteger(index) || index < 0 || index >= queue.length) index = 0;

    core.queue = queue;
    core.index = index;
    core.track = queue[index];
    core.paused = false;
    await writeCore(room, core);
    await recordHistory(room, core.track);
    await emit(room, { type: "load", track: core.track, volume: core.volume, muted: core.muted });
    return { ok: true };
  }

  if (type === "toggle") {
    if (!core.track) return { error: "Nothing loaded yet" };
    core.paused = !core.paused;
    await writeCore(room, core);
    await emit(room, { type: core.paused ? "pause" : "play" });
    return { ok: true };
  }

  if (type === "next" || type === "prev") {
    if (!core.queue.length) return { error: "Queue is empty" };
    const step = type === "next" ? 1 : -1;
    const next = core.index + step;
    if (next < 0 || next >= core.queue.length) return { error: "End of queue" };
    core.index = next;
    core.track = core.queue[next];
    core.paused = false;
    await writeCore(room, core);
    await recordHistory(room, core.track);
    await emit(room, { type: "load", track: core.track, volume: core.volume, muted: core.muted });
    return { ok: true };
  }

  if (type === "volume") {
    const value = Number(input.value);
    if (!Number.isFinite(value)) return { error: "Bad volume" };
    core.volume = Math.max(0, Math.min(100, Math.round(value)));
    core.muted = core.volume === 0;
    await writeCore(room, core);
    await emit(room, { type: "volume", value: core.volume, muted: core.muted });
    return { ok: true };
  }

  if (type === "stop") {
    core.paused = true;
    await writeCore(room, core);
    await emit(room, { type: "pause" });
    return { ok: true };
  }

  return { error: "Unknown command" };
}

/* Called when the TV reports a track finished. The queue advances here,
   never on the TV, so a reload cannot desync it. */
export async function advance(room) {
  const core = await readCore(room);
  if (!core.queue.length) return { error: "Queue is empty" };

  const next = core.index + 1;
  if (next >= core.queue.length) {
    core.paused = true;
    await writeCore(room, core);
    await emit(room, { type: "pause" });
    return { ok: true, done: true };
  }

  core.index = next;
  core.track = core.queue[next];
  core.paused = false;
  await writeCore(room, core);
  await recordHistory(room, core.track);
  await emit(room, { type: "load", track: core.track, volume: core.volume, muted: core.muted });
  return { ok: true };
}
